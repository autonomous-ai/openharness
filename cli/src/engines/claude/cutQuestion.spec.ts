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

/** Claude Code 2.1.339's own dialogs, real captures (__fixtures__/README.md). */
const own = (name: string) => screen.inspect(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8'))
const viewOf = (read: ReturnType<typeof own>) => (read.question?.kind === 'question' ? read.question : null)

describe('Claude Code 2.1.339 question dialogs', () => {
  // Its multi-select footer, `↑/↓ to navigate · Space to toggle · Esc to cancel`, says no Enter.
  it.each(['question-multi-2.1.339-60x20.txt', 'question-multi-2.1.339-60x26.txt'])('reads the multi-select %s as a question', (name) => {
    const read = own(name)
    expect(read.messageHold).toBe('question_open')
    expect(viewOf(read)?.multi).toBe(true)
  })

  // Scrolled to its last option's description, a dialog taller than the pane shows none of its numbered rows: only
  // `↑ 26 more lines` over its footer.
  it('reads a dialog showing none of its rows as open, not to announce', () => {
    const read = own('question-huge-2.1.339-60x12.txt')
    expect(read.messageHold).toBe('question_open')
    expect(viewOf(read)?.partial).toBe(true)
  })

  // A short pane marks the row that runs off its bottom (`↓ 2. Postgres`): still an option.
  it('reads a row under its scroll marker as an option', () => {
    expect(viewOf(own('question-2opt-2.1.339-60x13.txt'))?.rows.map((row) => row.label)).toEqual(['Redis', 'Postgres'])
  })

  // 2.1.339 names its free-text row `Type something else` (earlier versions `Type something.`). It opens an editor,
  // so the dial is never offered it as an option, whole or cut.
  it.each([['question-4opt-2.1.339-60x24.txt', 4], ['question-4opt-2.1.339-60x20.txt', null]] as const)(
    'reads the free-text row of %s apart from the options', (name, count) => {
      const view = viewOf(own(name))
      expect(view?.rows.map((row) => row.label)).not.toContain('Type something else')
      if (count !== null) expect(view?.rows).toHaveLength(count)
      expect(view?.typeRow?.label).toBe('Type something else')
    })
})
