/**
 * `maskPaneView`: a pane's question is read with each key masked, so every client the core shapes it for shows
 * `[secret]`. Every secret here is fake, joined at run time.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { PaneView, QuestionRow, QuestionView } from '../engines/facets/screen.js'
import { maskPaneView } from './paneQuestionMask.js'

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
