/**
 * The row right over Claude Code's box (#6412). A level chosen in a turn is in no record: Claude Code 2.1.358 says it on that
 * row for some 8 s. The screens are its own, taken in a turn offline at 42, 80 and 200 columns (made-up prompts).
 */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { screenReading } from '../worker/screenProtocol.js'
import { screen } from './screen.js'

const SCREENS = JSON.parse(readFileSync(new URL('./__fixtures__/chosen-level-2.1.358.json', import.meta.url), 'utf8')) as Record<string, string>
const chose = (text: string, columns?: number) => { const read = screen.inspect(text, columns); expect(screenReading(read)).toBe(true); return read.chose }

it.each([42, 80, 200])('reads the level Claude Code says was chosen, at %i columns', columns => {
  for (const [name, level] of [['notice', 'high'], ['ultracode', 'ultracode'], ['off', 'high'], ['auto', 'auto']]) {
    expect(chose(SCREENS[`${name} ${columns}`]!, columns), name).toBe(level)
  }
})

it.each([42, 80, 200])('reads none in an answer that ends in the same words, streamed or over, at %i columns', columns => {
  const text = SCREENS[`answer ${columns}`]!, rows = text.split('\n')
  expect(text.replace(/\s+/g, ' ')).toContain('Set effort level to max')
  expect(chose(text, columns)).toBeUndefined()
  // Every other row of the screen may hold them: over the row, in the box, under it.
  const notice = rows.findLastIndex(row => row.includes('/effort'))
  expect(rows[notice + 1]).toContain('───')
  for (let at = 0; at < rows.length; at++) {
    if (at === notice || at === notice + 1 || at === notice + 2) continue
    expect(chose(rows.with(at, '  Set effort level to max (this session only)').join('\n'), columns), String(at)).toBeUndefined()
  }
  expect(chose(rows.with(notice + 2, '❯ Set effort level to max (this session only)').join('\n'), columns)).toBeUndefined()
})

// The row is the list's last one while a `/` or `@` list is open: a skill's own description, wrapped. An editor open in the
// pane can draw a box's rows too.
it('reads none in a description of the open list, whoever wrote it, nor in a file on the screen', () => {
  for (const name of ['stop-list-2.1.358-80x24', 'ide-slash-2.1.358-80x24']) {
    const list = readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8')
    const rows = list.split('\n'), last = rows.findLastIndex(row => /auto-summarizing|environment variables/.test(row))
    for (const words of ['Set effort level to max', 'Ultracode on (this session', 'Set effort to max']) {
      const row = ' '.repeat(78 - words.length) + words
      expect(chose(rows.with(last, row).join('\n'), 80), `${name}: ${words}`).toBeUndefined()
    }
  }
  const file = ['# Notes', '  Set effort level to max', '─'.repeat(80), '❯ ', '─'.repeat(80), 'more'].join('\n')
  expect(chose(file, 80)).toBeUndefined()
  // Drawn to its own rule's edge, it still ends where the pane does not; nor is a pane of no known width read.
  const drawn = ['# Notes', 'Set effort level to max'.padStart(38), '─'.repeat(40), '❯ ', '─'.repeat(40), 'more'].join('\n')
  for (const columns of [41, 80, 200, undefined]) expect(chose(drawn, columns), String(columns)).toBeUndefined()
})

// The session's name stands in the box's top rule: a wide letter takes two columns there, an accent of its own none.
it.each(['作業', '작업', 'vie\u0323\u0302c'])('reads the level over the box of a session named %s', name => {
  const rows = SCREENS['notice 80']!.split('\n'), rule = rows.findIndex(row => row.includes('Set effort level to high')) + 1
  rows[rule] = `${'─'.repeat(73)} ${name} ─`
  expect(chose(rows.join('\n'), 80)).toBe('high')
})

it('says a notice in words it does not know is one, and guesses no level', () => {
  const told = (words: string) => chose(SCREENS['notice 80']!.replace(/ *\u001b\[38;5;248mSet effort level to high[^\u001b]*/, words.padStart(78)), 80)
  for (const words of ['Set effort to high', 'Set effort level to hi…', 'Set effort level to highest', 'Effort level now high', 'Ultracode off. Effort s…']) expect(told(words), words).toBeNull()
  for (const words of ['◐ medium · /effort', 'Tip: Set effort level to max']) expect(told(words), words).toBeUndefined()
})
