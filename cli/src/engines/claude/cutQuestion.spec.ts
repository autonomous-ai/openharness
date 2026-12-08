import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { shortPane } from '../../testing/shortPane.js'
import { screen } from './screen.js'

/**
 * A Claude Code question dialog taller than its pane, in the fullscreen renderer that keeps no history (#4872): its top is
 * cut. With its question line gone it is still an open dialog that holds every message, but there is nothing to announce.
 */
const lib = (name: string) => readFileSync(new URL(`../../lib/__fixtures__/${name}`, import.meta.url), 'utf8')

describe('a Claude Code question cut at its top', () => {
  // Row 1 at the pane's top row, the question line over it cut: the text above row 1 is not the question.
  it('reads a dialog without its question line as open, not to announce', () => {
    const read = screen.inspect(shortPane(lib('question-single.txt'), 9))
    expect(read.question).toMatchObject({ kind: 'question', partial: true })
    expect(read.messageHold).toBe('question_open')
  })

  it('reads a dialog with its question line on screen as the question', () => {
    const read = screen.inspect(shortPane(lib('question-single.txt'), 11))
    expect(read.question).toMatchObject({ kind: 'question', question: 'Which drink would you like?' })
    expect(read.question).not.toHaveProperty('partial')
    expect(read.messageHold).toBe('question_open')
  })
})
