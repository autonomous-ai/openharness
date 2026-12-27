import { readdirSync, readFileSync } from 'node:fs'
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

  // Not recorded: no capture hides a thousand lines, so the separator is a guess at how that is written.
  it('reads it so with over a thousand lines hidden', () => {
    const huge = readFileSync(new URL('./__fixtures__/question-huge-2.1.339-60x12.txt', import.meta.url), 'utf8')
    const read = screen.inspect(huge.replace('↑ 26 more', '↑ 1,026 more'))
    expect(read.messageHold).toBe('question_open')
    expect(viewOf(read)?.partial).toBe(true)
  })

  // A short pane marks the last row it draws (`↓ 2. Postgres`): more are under its edge, so none is offered (#6258).
  it('offers no answer of a dialog whose rows run off its bottom', () => {
    expect(viewOf(own('question-2opt-2.1.339-60x13.txt'))).toMatchObject({ question: expect.stringMatching(/^Which cache/), rows: [{ label: 'Choose', onComputer: true }] })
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

// Its id rests on which asking it is, and on its place in its call (#6153): with its tabs cut off, only the footer says
// whether the call has another question.
describe('what names a question of Claude Code', () => {
  const MARK = /^[0-9a-f]{8}$/
  const named = (view: ReturnType<typeof viewOf>) => [view?.mark, view?.place]
  // `huge` shows none of its rows, and `typed` has words in its Type something row.
  const fixtures = readdirSync(new URL('./__fixtures__/', import.meta.url)).filter((name) => /^question-(?!huge|typed)/.test(name))

  it.each(fixtures.filter((name) => !name.startsWith('question-tabs')))('%s: a call of one question', (name) => {
    expect(named(viewOf(own(name)))).toEqual([expect.stringMatching(MARK), 0])
  })

  it.each(fixtures.filter((name) => name.startsWith('question-tabs')))('%s: one of several, which one not on screen', (name) => {
    expect(named(viewOf(own(name)))).toEqual([expect.stringMatching(MARK), null])
  })

  it.each([['question-single.txt', 0], ['question-multi.txt', 0]])('%s: a call of one question, its tab on screen', (name, place) => {
    expect(viewOf(screen.inspect(lib(name)))?.place).toBe(place)
  })

  it('reads the tab on screen, answered or not, and never says it to be the only question', () => {
    const on = (text: string) => `\u001b[48;5;153m${text}\u001b[49m`
    const bar = (tabs: string) => viewOf(screen.inspect(lib('question-tabs.txt').replace('←  ☐ Colors  ☐ Size', `← ${tabs}`)))?.place
    expect(bar(`${on(' ☐ Colors ')} ☐ Size`)).toBe(1)
    expect(bar(` ☒ Colors ${on(' ☐ Size ')}`)).toBe(2)
    expect(bar(`${on(' ☒ Colors ')} ☐ Size`)).toBe(1)
    expect(bar(' ☐ Colors  ☐ Size')).toBeNull()
  })

  it('reads the only question by a footer a narrow pane wraps between its words', () => {
    const footer = 'Enter to select · ↑/↓ to navigate · Esc to cancel'
    const pane = lib('question-single.txt')
    expect(pane.split(footer)).toHaveLength(2)
    expect(viewOf(screen.inspect(pane.replace(footer, 'Enter to select · ↑/↓ to \nnavigate · Esc to cancel')))?.place).toBe(0)
  })

  // Since 2.1.339 its `Ask` line says it, at every width: at 43 columns its footer names neither key.
  it.each([
    ['ask-one-2.1.357-80x24.txt', 0], ['ask-one-2.1.357-43x24.txt', 0],
    ['ask-many-2.1.357-80x24.txt', 0], ['ask-many-on-submit-2.1.357-80x24.txt', 0],
    ['ask-many-2.1.357-43x24.txt', 0], ['ask-many-on-submit-2.1.357-43x24.txt', 0],
    ['ask-first-2.1.357-80x24.txt', 1], ['ask-second-2.1.357-80x24.txt', 2], ['ask-first-again-2.1.357-80x24.txt', 1],
    ['ask-second-2.1.357-60x24.txt', 2], ['ask-second-light-2.1.357-80x24.txt', 2], ['ask-three-second-2.1.357-80x24.txt', 2],
    ['ask-four-first-2.1.357-43x24.txt', 1], ['ask-four-second-2.1.357-43x24.txt', 2],
    ['ask-four-third-2.1.357-43x24.txt', 3], ['ask-four-fourth-2.1.357-43x24.txt', 4],
  ])('%s: its place by the line over it', (name, place) => {
    expect(named(viewOf(own(name)))).toEqual([expect.stringMatching(MARK), place])
  })

  // In doubt where that line can't be told, whatever the footer names: only an older footer (`Esc`) says it alone.
  it('says no place for an `Ask` line that is cut off or can\'t be split', () => {
    const drawn = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')
    const place = (capture: string) => named(viewOf(screen.inspect(capture)))
    expect(place(drawn('ask-one-2.1.357-80x24.txt').split('\n').slice(2).join('\n'))).toEqual([expect.stringMatching(MARK), null])
    const unsplit = drawn('ask-second-2.1.357-80x24.txt').replace('Drink', 'Side    dish')
    expect(place(unsplit)).toEqual([expect.stringMatching(MARK), null])
    // Nor is an older bar taken that a message over it quotes.
    expect(place(`←  ☒ Cache \u001b[48;5;153m ☐ Queue \u001b[49m ✔ Submit  →\n${unsplit}`)).toEqual([expect.stringMatching(MARK), null])
  })

  // The older bar in one of the person's own message rows, which stand on a background as an open tab does.
  it('takes no bar a message quotes for the question\'s own', () => {
    const quote = '\u001b[48;5;237m❯ \u001b[38;5;231mIt stops here:\u001b[39m \n  \u001b[38;5;231m←  ☐ Cache  ☐ Queue  ✔ Submit  →\u001b[39m \n\u001b[49m\n'
    const drawn = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')
    const place = (capture: string) => named(viewOf(screen.inspect(`${quote}${capture}`)))
    // 2.1.339 draws the `Ask` line over a footer that still writes `Esc`: one of several, its line not to be split.
    const second = drawn('ask-second-2.1.357-80x24.txt').replace('enter to select · esc to cancel', 'Enter to select · Esc to cancel')
    expect(second).toContain('←/→ to switch · Enter to select · Esc to cancel')
    expect(place(second)).toEqual([expect.stringMatching(MARK), 2])
    expect(place(second.replace('Drink', 'Side    dish'))).toEqual([expect.stringMatching(MARK), null])
    // An older call's only question.
    expect(place(drawn('question-2opt-2.1.337-60x17.txt'))).toEqual([expect.stringMatching(MARK), 0])
  })

  // Between two redraws the question's line can be blank: it is read again at the next look, never as the line over it.
  it.each(['ask-one-2.1.357-80x24.txt', 'ask-second-2.1.357-80x24.txt', 'ask-four-third-2.1.357-43x24.txt'])('%s: its `Ask` line is not its question', (name) => {
    const capture = readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')
    const asked = viewOf(screen.inspect(capture))!
    expect(asked.question).toMatch(/\?$/)
    expect(asked.dialog).not.toContain('Ask')
    expect(viewOf(screen.inspect(capture.replace(asked.question, '')))?.question).toBe('')
  })

  it('names nothing for a menu of its own or a screen it walks', () => {
    for (const name of ['usage-limit-menu-2.1.346-60x20.txt', 'cloud-launch-question-2.1.351-from-source.txt']) {
      const view = viewOf(own(name))
      expect(view?.rows.length).toBeGreaterThan(1)
      expect(named(view)).toEqual([undefined, undefined])
    }
  })

  it('a mark is its words\': the same with a box ticked, another when a word is', () => {
    const many = readFileSync(new URL('./__fixtures__/question-multi-2.1.339-60x26.txt', import.meta.url), 'utf8')
    const mark = (capture: string) => viewOf(screen.inspect(capture))?.mark
    expect(mark(many.replace(/\[ \]/, '[✔]'))).toBe(mark(many))
    expect(mark(many.replace('Postgres', 'SQLite'))).not.toBe(mark(many))
  })
})
