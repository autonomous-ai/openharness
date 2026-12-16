/**
 * `maskPaneView`: a pane's question is read with each key masked, so every client the core shapes it for shows
 * `[secret]`. Every secret here is fake, joined at run time.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { PaneView, QuestionRow, QuestionView } from '../engines/facets/screen.js'
import { maskPaneView } from './paneQuestionMask.js'
import { stripAnsi } from '../engines/kit/questionPane.js'

const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const OTHER_KEY = fake('sk-', 'Other0Key'.repeat(3))
const leaks = (text: string, key: string) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))

const row = (number: string, label: string, extra: Partial<QuestionRow> = {}): QuestionRow => ({ number, label, checked: false, ...extra })
const question = (rows: QuestionRow[], extra: Partial<QuestionView> = {}): QuestionView =>
  ({ kind: 'question', question: 'Which one?', rows, multi: false, typeRow: null, ...extra })
const labels = (view: ReturnType<typeof maskPaneView>) => (view?.kind === 'question' ? view.rows.map((r) => r.label) : [])
/** Read off a pane with nothing else on it: no run broken at its edge. */
const mask = (view: PaneView, place: number | null = null) => maskPaneView(view, '', place)

describe('maskPaneView', () => {
  it('masks the question, the labels and the free-text row', () => {
    const view = mask(question([row('1', `Use ${KEY}`), row('2', 'No')], {
      question: `Deploy with ${KEY}?`, typeRow: row('3', `Type ${KEY}`),
    }))
    if (view?.kind !== 'question') throw new Error('not a question')
    expect(view.question).toBe('Deploy with [secret]?')
    expect(labels(view)).toEqual(['Use [secret]', 'No'])
    expect(view.typeRow?.label).toBe('Type [secret]')
    expect(leaks(JSON.stringify(view), KEY)).toBe(false)
  })

  it('leaves numbers, checks, walks and the whole dialog as they are', () => {
    const dialog = `$ export OPENAI_API_KEY=${KEY}\n1. Yes\n2. No`
    const view = mask(question([row('1', `Yes ${KEY}`, { checked: true, walk: 'down' }), row('2', 'No')], {
      permission: true, enterSubmits: true, multi: true, dialog,
    }))
    if (view?.kind !== 'question') throw new Error('not a question')
    expect(view.rows).toEqual([row('1', 'Yes [secret]', { checked: true, walk: 'down' }), row('2', 'No')])
    // The approval's id and the pair's floor rest on the whole dialog as painted (spec Decision 8).
    expect(view.dialog).toBe(dialog)
    expect(view).toMatchObject({ permission: true, enterSubmits: true, multi: true })
  })

  it('leaves a review view and no view as they are', () => {
    const review = { kind: 'review' as const, submitRow: '1' }
    expect(mask(review)).toBe(review)
    expect(mask(null)).toBeNull()
  })

  it('two options that mask to the same words get their row numbers', () => {
    const view = mask(question([row('1', `Use ${KEY}`), row('2', `Use ${OTHER_KEY}`), row('3', 'No')]))
    expect(labels(view)).toEqual(['(1) Use [secret]', '(2) Use [secret]', 'No'])
  })

  it('options that differ only in case or a trailing dot after masking are numbered too', () => {
    const view = mask(question([row('1', `Use ${KEY}.`), row('2', `use ${OTHER_KEY}`)]))
    expect(labels(view)).toEqual(['(1) Use [secret].', '(2) use [secret]'])
  })

  it('two options the same before masking stay as they are', () => {
    const view = mask(question([row('1', `Use ${KEY}`), row('2', `Use ${KEY}`)]))
    expect(labels(view)).toEqual(['Use [secret]', 'Use [secret]'])
  })

  it('numbers an option by its own row number, as the pane shows it', () => {
    const view = mask(question([row('2', `Use ${KEY}`), row('3', `Use ${OTHER_KEY}`)], {
      typeRow: row('4', 'Type something.'),
    }))
    if (view?.kind !== 'question') throw new Error('not a question')
    expect(labels(view)).toEqual(['(2) Use [secret]', '(3) Use [secret]'])
    expect(view.typeRow?.label).toBe('Type something.')
  })

  it('numbers a row the pane walks to, which shows no number, by its place from 1', () => {
    const view = mask(question([row('0', `Allow ${KEY}`, { walk: 'right' }), row('1', `Allow ${OTHER_KEY}`, { walk: 'right' })]))
    expect(labels(view)).toEqual(['(1) Allow [secret]', '(2) Allow [secret]'])
  })

  it('two long options that read the same up to the dial\'s 80-byte cut are numbered', () => {
    const tail = 'with oat milk and no sugar, served hot in the tall blue mug'
    const view = mask(question([row('1', `Use ${KEY} ${tail} by the door`), row('2', `Use ${OTHER_KEY} ${tail} by the window`)]))
    expect(labels(view)).toEqual([`(1) Use [secret] ${tail} by the door`, `(2) Use [secret] ${tail} by the window`])
  })

  it('an option whose masked label starts with another\'s is numbered', () => {
    const view = mask(question([row('1', `Use ${KEY}`), row('2', `Use ${OTHER_KEY} today`), row('3', 'No')]))
    expect(labels(view)).toEqual(['(1) Use [secret]', '(2) Use [secret] today', 'No'])
  })

  it('options that start alike before masking stay as they are', () => {
    const view = mask(question([row('1', 'Yes'), row('2', `Yes, and don't ask again for: curl ${KEY}`), row('3', 'No')]))
    expect(labels(view)).toEqual(['Yes', 'Yes, and don\'t ask again for: curl [secret]', 'No'])
  })

  it('a question whose words hold a key gains its tab\'s place', () => {
    const view = mask(question([row('1', 'Yes')], { question: `Use ${KEY}?` }), 2)
    expect(view?.kind === 'question' && view.question).toBe('(2) Use [secret]?')
  })

  it('a question with no key, or with no tab, gains no place', () => {
    expect(mask(question([row('1', 'Yes')], { question: 'Deploy now?' }), 2)).toMatchObject({ question: 'Deploy now?' })
    expect(mask(question([row('1', 'Yes')], { question: `Use ${KEY}?` }))).toMatchObject({ question: 'Use [secret]?' })
  })

  it('reads a label as the core does: its copy of norm is the same as the core\'s', () => {
    // Neither copy is exported, and the core's files are not changed for a test: the functions are compared as written.
    const norm = (file: string) => {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8')
      const found = /^function norm\(value: string\): string \{\n[\s\S]*?\n\}$/m.exec(source)
      expect(found, file).not.toBeNull()
      return found![0]
    }
    const mine = norm('./paneQuestionMask.ts')
    expect(norm('./questionController.ts')).toBe(mine)
    expect(norm('../engines/kit/questionPane.ts')).toBe(mine)
  })
})

/**
 * An option the reading joined over lines the pane wrapped (engines/kit/questionPane.ts `readRow`, #5529): a key the pane
 * broke at a join is cut there, and only the option's own lines are looked at for a break.
 */
describe('maskPaneView on an option read over lines the pane wrapped', () => {
  const DIALOG = ['', '❯ 1. ROW', 'TAIL', '  2. Keep it', '', 'Enter to select · Esc to cancel']
  const pane = (rule: number, rowLine: string, tail: string) =>
    ['─'.repeat(rule), 'Which key?', ...DIALOG].join('\n').replace('❯ 1. ROW', rowLine).replace('TAIL', tail)
  const SHORT_KEY = fake('sk-proj-', 'Ab3dEf6hIj9lMn2pQr5t')
  const rowLine = `❯ 1. Use the old key in the vault, ${SHORT_KEY.slice(0, 5)}`
  const joined = question([row('1', `Use the old key in the vault, ${SHORT_KEY.slice(0, 5)} ${SHORT_KEY.slice(5)}`), row('2', 'Keep it')])

  it('cuts a key broken across a line that fills the pane, however short its first piece', () => {
    expect(rowLine).toHaveLength(40)
    const view = maskPaneView(joined, pane(40, rowLine, `     ${SHORT_KEY.slice(5)}`), null)
    expect(leaks(JSON.stringify(view), SHORT_KEY)).toBe(false)
    expect(labels(view)).toEqual(['Use the old key in the vault,…', 'Keep it'])
  })

  it('cuts a key broken at an engine\'s right margin, short of the pane\'s edge', () => {
    const view = maskPaneView(joined, pane(42, rowLine, `     ${SHORT_KEY.slice(5)}`), null)
    expect(leaks(JSON.stringify(view), SHORT_KEY)).toBe(false)
    expect(labels(view)).toEqual(['Use the old key in the vault,…', 'Keep it'])
  })

  // Claude Code 2.1.339's fullscreen dialog, which draws no rule: its widest line is a wrap that ends at its 58th column
  // (`get slower under load and the table needs a nightly`), here made row 2's first line.
  it('keeps the whole label of an option whose first line ends at the widest line on screen', () => {
    const words = '\u001b[38;5;246mget slower under load and the table needs a nightly'
    const capture = readFileSync(new URL('../engines/claude/__fixtures__/question-4opt-2.1.339-60x24.txt', import.meta.url), 'utf8')
      .replace(`       ${words}`, `    2. ${words}`)
    expect(Math.max(...stripAnsi(capture).split('\n').map((line) => line.trimEnd().length))).toBe(stripAnsi(`    2. ${words}`).length)
    const label = 'get slower under load and the table needs a nightly vacuum to keep its size down.'
    expect(labels(maskPaneView(question([row('2', label)]), capture, null))).toEqual([label])
  })

  it('leaves an option whole that holds the words of a question the pane wrapped', () => {
    const capture = ['─'.repeat(40), 'Should the cache live in the database', 'layer for now?', '', '❯ 1. Put it in the database layer',
      '  2. Keep it in memory', '', 'Enter to select · Esc to cancel'].join('\n')
    const view = maskPaneView(question([row('1', 'Put it in the database layer'), row('2', 'Keep it in memory')], { question: 'layer for now?' }), capture, null)
    expect(labels(view)).toEqual(['Put it in the database layer', 'Keep it in memory'])
  })

  // A minified bundle on one line, as `tmux capture-pane -J` keeps it: wider than any row, and broken at its end.
  it('leaves an option whole that holds the words of a long line above the dialog', () => {
    const capture = [`${'a=1;b=function(){return(c)}'.repeat(2300)} loadModules`, 'first', '', 'Which one?', '',
      '❯ 1. Call loadModules first', '  2. Skip it', '', 'Enter to select · Esc to cancel'].join('\n')
    const view = maskPaneView(question([row('1', 'Call loadModules first'), row('2', 'Skip it')]), capture, null)
    expect(labels(view)).toEqual(['Call loadModules first', 'Skip it'])
  })
})
