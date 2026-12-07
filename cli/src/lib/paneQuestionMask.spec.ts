/**
 * `maskPaneView`: a pane's question is read with each key masked, so every client the core shapes it for shows
 * `[secret]`. Every secret here is fake, joined at run time.
 */
import { describe, expect, it } from 'vitest'
import type { QuestionRow, QuestionView } from '../engines/facets/screen.js'
import { maskPaneView } from './paneQuestionMask.js'

const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const OTHER_KEY = fake('sk-', 'Other0Key'.repeat(3))
const leaks = (text: string, key: string) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))

const row = (number: string, label: string, extra: Partial<QuestionRow> = {}): QuestionRow => ({ number, label, checked: false, ...extra })
const question = (rows: QuestionRow[], extra: Partial<QuestionView> = {}): QuestionView =>
  ({ kind: 'question', question: 'Which one?', rows, multi: false, typeRow: null, ...extra })
const labels = (view: ReturnType<typeof maskPaneView>) => (view?.kind === 'question' ? view.rows.map((r) => r.label) : [])

describe('maskPaneView', () => {
  it('masks the question, the labels and the free-text row', () => {
    const view = maskPaneView(question([row('1', `Use ${KEY}`), row('2', 'No')], {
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
    const view = maskPaneView(question([row('1', `Yes ${KEY}`, { checked: true, walk: 'down' }), row('2', 'No')], {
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
    expect(maskPaneView(review)).toBe(review)
    expect(maskPaneView(null)).toBeNull()
  })

  it('two options that mask to the same words get their row numbers', () => {
    const view = maskPaneView(question([row('1', `Use ${KEY}`), row('2', `Use ${OTHER_KEY}`), row('3', 'No')]))
    expect(labels(view)).toEqual(['Use [secret] (1)', 'Use [secret] (2)', 'No'])
  })

  it('options that differ only in case or a trailing dot after masking are numbered too', () => {
    const view = maskPaneView(question([row('1', `Use ${KEY}.`), row('2', `use ${OTHER_KEY}`)]))
    expect(labels(view)).toEqual(['Use [secret]. (1)', 'use [secret] (2)'])
  })

  it('two options the same before masking stay as they are', () => {
    const view = maskPaneView(question([row('1', `Use ${KEY}`), row('2', `Use ${KEY}`)]))
    expect(labels(view)).toEqual(['Use [secret]', 'Use [secret]'])
  })

  it('numbers an option by its place among the options, the free-text row not counted', () => {
    const view = maskPaneView(question([row('2', `Use ${KEY}`), row('3', `Use ${OTHER_KEY}`)], {
      typeRow: row('4', 'Type something.'),
    }))
    if (view?.kind !== 'question') throw new Error('not a question')
    expect(labels(view)).toEqual(['Use [secret] (1)', 'Use [secret] (2)'])
    expect(view.typeRow?.label).toBe('Type something.')
  })

  it('a question whose words hold a key gains its tab\'s place', () => {
    const view = maskPaneView(question([row('1', 'Yes')], { question: `Use ${KEY}?` }), 2)
    expect(view?.kind === 'question' && view.question).toBe('Use [secret]? (2)')
  })

  it('a question with no key, or with no tab, gains no place', () => {
    expect(maskPaneView(question([row('1', 'Yes')], { question: 'Deploy now?' }), 2)).toMatchObject({ question: 'Deploy now?' })
    expect(maskPaneView(question([row('1', 'Yes')], { question: `Use ${KEY}?` }))).toMatchObject({ question: 'Use [secret]?' })
  })
})
