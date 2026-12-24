import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { QuestionView } from '../facets/screen.js'
import { joinHookQuestion } from '../../lib/questionController.js'
import { screen } from './screen.js'

/**
 * #6166: Claude Code 2.1.357 draws a question that wraps behind a `│ ` gutter, each of its lines, right under its `Ask`
 * line. The gutter is the frame's, told by that place: the question is its lines' words, joined, and the AskUserQuestion
 * hook's words join it.
 */
const own = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')
const viewOf = (capture: string) => { const view = screen.inspect(capture).question; return view?.kind === 'question' ? view : null }
const asked = 'Which of these fruits should go into the big bowl for the garden party on Sunday afternoon?'
const hook = { question: asked, options: ['Apple', 'Pear', 'Plum'] }

describe('Claude Code: a question that wraps behind its gutter', () => {
  it.each(['ask-wrapped-2.1.357-80x30.txt', 'ask-wrapped-2.1.357-60x30.txt', 'ask-wrapped-2.1.357-43x30.txt', 'ask-wrapped-light-2.1.357-60x30.txt'])(
    '%s: read whole, with no gutter, and the hook\'s words join it', (name) => {
      const view = viewOf(own(name))
      expect(view).toMatchObject({ question: asked, multi: true })
      expect(view?.rows.map((row) => row.label)).toEqual(['Apple', 'Pear', 'Plum'])
      expect(joinHookQuestion(view as QuestionView, [hook])).toMatchObject({ question: asked })
    })

  // A made-up run longer than a row, as a key would be: Claude Code breaks it inside at its gutter's wrap, two cells
  // short of its frame (78 of 80, 41 of 43). No letter past the first such row is told.
  it.each([
    ['ask-run-2.1.357-80x30.txt', 'Which of these fruits go with\u2026'],
    ['ask-run-2.1.357-43x30.txt', 'Which of these fruits go with\u2026'],
    ['ask-run-alone-2.1.357-80x30.txt', '\u2026'],
    ['ask-run-alone-2.1.357-43x30.txt', '\u2026'],
  ])('%s: a run broken inside is cut before it', (name, question) => {
    const view = viewOf(own(name))
    expect(view?.question).toBe(question)
    expect(view?.question).not.toMatch(/Kx7|Lr9|end/)
  })

  // Built from the 80-column capture, its colours aside: its question's two lines swapped for others.
  const lines = own('ask-wrapped-2.1.357-80x30.txt').replace(/\u001b\[[0-9;]*m/g, '').split('\n')
  const at = lines.findIndex((line) => line.includes('\u2502 Which of these fruits'))
  const swapped = (rows: string[]) => [...lines.slice(0, at), ...rows, ...lines.slice(at + 2)].join('\n')

  it('keeps a "│" of the question\'s own words', () => {
    expect(viewOf(swapped(['  \u2502 Is a \u2502 b the pipe the shell reads', '  \u2502 between two commands?']))?.question)
      .toBe('Is a \u2502 b the pipe the shell reads between two commands?')
  })

  it('keeps a question of one line that begins with "│": Claude Code draws no gutter for one line', () => {
    expect(viewOf(swapped(['  \u2502 Pick the fruit you like']))?.question).toBe('\u2502 Pick the fruit you like')
  })

  it('cuts a line full to the wrap before its last run: it may have broken a word', () => {
    const full = `  \u2502 Which of these ${'x'.repeat(78 - 19)}`
    expect(full.length).toBe(78)
    expect(viewOf(swapped([full, '  \u2502 yz fruits?']))?.question).toBe('Which of these\u2026')
  })

  // Short of the wrap too, a run that reads as one with the next row's first run where the mask would hide it whole is
  // cut there, as a command's rows are (lib/paneQuestionMask.ts).
  it('cuts before a run that the next row\'s first run completes as one the mask hides', () => {
    expect(viewOf(swapped(['  \u2502 Is ghp_abcdefghijklmnop', '  \u2502 qrstuvwxyz0123456789 the one?']))?.question).toBe('Is\u2026')
  })

  it('cuts there too when a later row is full and cut by its reader', () => {
    const full = `  \u2502 qrstuvwxyz0123456789 the ${'x'.repeat(78 - 29)}`
    expect(full.length).toBe(78)
    expect(viewOf(swapped(['  \u2502 Is ghp_abcdefghijklmnop', full, '  \u2502 yy one?']))?.question).toBe('Is\u2026')
  })

  it('cuts there too when the full row is one run, so its reader cuts right at the break before it', () => {
    const full = `  \u2502 ${'q'.repeat(74)}`
    expect(full.length).toBe(78)
    expect(viewOf(swapped(['  \u2502 Is ghp_abcdefghijklmnop', full, '  \u2502 yy one?']))?.question).toBe('Is\u2026')
  })

  it('joins two rows at a space where their runs read as nothing hidden', () => {
    expect(viewOf(swapped(['  \u2502 Is abcdefghijklmnop', '  \u2502 qrstuvwxyz0123456789 the one?']))?.question)
      .toBe('Is abcdefghijklmnop qrstuvwxyz0123456789 the one?')
  })

  it('takes no gutter from rows that are not right under the Ask line', () => {
    const view = viewOf(swapped(['  Say which:', '  \u2502 Which of these', '  \u2502 fruits?']))
    expect(view?.question).toBe('\u2502 fruits?')
  })
})
