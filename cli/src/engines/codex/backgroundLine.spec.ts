/**
 * The line Codex leaves over its box for the commands that run on after a turn (#6127), on real screens of 0.180.0
 * (`__fixtures__/background-*`, and `stop-*` for a turn at work). A screen made from one says so.
 */
import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { screen } from './screen.js'

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8')
const read = (capture: string) => {
  const { busy, background, waits } = screen.inspect(capture)
  return { busy, background, waits }
}
const over = (background?: number) => ({ busy: false, background, waits: undefined })
const WAITING = fixture('background-waiting-0.180.0-130x40')
const LINE = '1 background terminal running · /ps to view · /stop to close'
/** [WAITING] with [change] made to its rows; `at` is the last row that holds the words. */
const redrawn = (change: (rows: string[], at: (words: string) => number) => void): string => {
  const rows = WAITING.split('\n')
  change(rows, (words) => {
    const found = rows.findLastIndex((row) => stripVTControlCharacters(row).includes(words))
    expect(found, words).toBeGreaterThanOrEqual(0)
    return found
  })
  return rows.join('\n')
}

describe('Codex 0.180.0, its turn over', () => {
  it.each([
    ['background-waiting-0.180.0-130x40', 1],
    // Two were left, one ended since.
    ['background-one-left-0.180.0-130x40', 1],
    ['background-waiting-0.180.0-42x24', 1],
    // Its line is cut before `running`.
    ['background-waiting-0.180.0-24x24', undefined],
  ])('%s: %s', (name, count) => {
    expect(read(fixture(name))).toEqual(over(count))
  })

  // Made from the first capture.
  it('says none from words it doesn\'t know', () => {
    expect(read(redrawn((rows, at) => { const row = at(LINE); rows[row] = rows[row].replace('1 background terminal running', '1 task running') }))).toEqual(over())
  })

  it('says none from the line quoted in an answer, in the box, or under it', () => {
    const none = (change: Parameters<typeof redrawn>[0]) => read(redrawn((rows, at) => { rows.splice(at(LINE), 1); change(rows, at) })).background
    expect(none((rows, at) => { rows.splice(at('Done.'), 0, `  ${LINE}`, '') })).toBeUndefined()
    expect(none((rows, at) => { rows[at('Ask Codex to do anything')] = `› ${LINE}` })).toBeUndefined()
    expect(none((rows, at) => { rows[at('stub-model default')] = `  ${LINE}` })).toBeUndefined()
  })

  // Codex draws its own line dim and nothing else, as no answer's row is: code in one is drawn in colours, a comment grey or italic.
  it.each([
    ['the line itself', `  ${LINE}`],
    ['the line itself, its count in bold', `  \u001b[1m1\u001b[0m${LINE.slice(1)}`],
    ['a sentence with its words', '\u001b[2m• \u001b[0mThere is 1 background terminal running.'],
    ['a comment in its code, dim and italic', `\u001b[2;3m  ${LINE}\u001b[0m`],
    ['the line in grey', `  \u001b[38;5;244m${LINE}\u001b[39m`],
    ['the line in a dim grey', `  \u001b[2;38;5;244m${LINE}\u001b[0m`],
    ['dim words that go on', '\u001b[2m  1 background terminal running the tests\u001b[0m'],
  ])('says none from an answer whose last row is %s', (_what, row) => {
    expect(read(redrawn((rows, at) => { rows[at(LINE)] = row }))).toEqual(over())
  })

  it.each(['', '…', ' ·', ' · /ps to v'])('reads its own line cut to `running%s`', (end) => {
    expect(read(redrawn((rows, at) => { rows[at(LINE)] = `\u001b[2m  1 background terminal running${end}\u001b[0m` }))).toEqual(over(1))
  })

  it('reads its own line in a capture with no styles', () => {
    expect(read(stripVTControlCharacters(WAITING)).background).toBe(1)
    for (const row of ['• There is 1 background terminal running.', '  1 background terminal running the tests']) {
      expect(read(stripVTControlCharacters(redrawn((rows, at) => { rows[at(LINE)] = row }))).background).toBeUndefined()
    }
  })

  // tmux writes a style once, and a row it runs on into holds none of its own.
  it('reads its own line where its dim runs on from the row above', () => {
    expect(read(redrawn((rows, at) => { const row = at(LINE); rows.splice(row - 1, 2, '\u001b[2m', `  ${LINE}\u001b[0m`) }))).toEqual(over(1))
  })

  it('counts with a draft in the box', () => {
    expect(read(redrawn((rows, at) => { rows[at('Ask Codex to do anything')] = '› half a thought' }))).toEqual(over(1))
  })
})

// The app's Stop reads the count during a turn (stopScreens.spec.ts), so it stays there: that a turn is at work is said by
// `busy`, and nothing says that Codex only waits.
describe('Codex 0.180.0, a turn at work', () => {
  it.each([
    ['stop-working-command-0.180.0-80x24', 1], ['stop-working-command-earlier-left-0.180.0-80x24', 2], ['stop-words-in-box-working-0.180.0-80x24', 1],
    ['stop-fresh-working-command-0.180.0-80x200', 1], ['stop-working-answer-0.180.0-80x24', undefined],
  ])('%s is busy and does not wait', (name, count) => {
    expect(read(fixture(name))).toEqual({ busy: true, background: count, waits: undefined })
  })
})
